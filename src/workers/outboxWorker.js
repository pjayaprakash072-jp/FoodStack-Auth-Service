const Outbox = require('../models/Outbox');

const {
  publishMessage
} = require('../utils/kafka/producer');

const processOutbox = async()=>{

  while(true){
    const now = new Date();                // taking current time.

    let event;                             // Store the picked event from mongoDB.
    try {
                                           // Find one event that is ready for processing
                                            // and lock it so another worker cannot pick it.
      event = await Outbox.findOneAndUpdate(

        {
          $or:[
            {
              status:"PENDING",             // the one whose retry time has arrieved.
              nextAttempt: {
                $lte:now
              }
            },
            {
              status:"PROCESSING",           // the one whose previous worker's lock expired.
              lockedUntil: {
                $lte:now
              }
            }
          ]
        },
        
        {                                    // Mark the event as currently being processed, lock it for 60sec and increase attempt.
          $set:{
            status:"PROCESSING",
            lockedUntil: new Date( Date.now()+60000)
          },
          $inc:{
            attempts:1
          }
        },


        {
          returnDocument:'after',             // Return the updated event document.
          sort:{
            createdAt:1                       // process older events first.
          }
        }
      )

      if(!event){                              // if now event exists, wait for 2 seconds.
        await new Promise(resolve => setTimeout(resolve,2000));
        continue;                              // skip remaining code and check again.
      }

      await publishMessage(event.topic,event.payload);// publish the event payload.

      await Outbox.updateOne(                 // if publishing succeeds, update the event in mongoDB.
        {
          _id:event._id,
          status:"PROCESSING"
        },
        {
          $set:{
            status:"PUBLISHED",
            publishedAt: new Date(),
            lockedUntil:null,
            latestError:null
          }
        }
      )

      console.log("Outbox event published:", event.eventId);
    } catch (error) {
      console.error("Outbox worker error",error);// print the error if event processing or publishing fails.

      if(event){                            // Continue retry handling only if an event was picked.
        const delay = Math.min(             // calculate retry delay using exponential backoff, max retry delay is 60sec.
          1000*(2**event.attempts),
          60000
        )

        await Outbox.updateOne(             // updated the failed event in mongoDB.
          {
            _id:event._id,
            status:"PROCESSING"
          },
          {
            $set:{
              status:"PENDING",
              nextAttempt: new Date( Date.now()+ delay),// schedule the next retyr time.
              lockedUntil: null,
              latestError: error.message
            }
          }
        )
      }
                                                        // wait 1 sec before starting the next iteration.
      await new Promise(resolve => setTimeout(resolve,1000))// a promise will give resovle/reject, here we maing keeping timeout for resolve fun.so it will wait for 1000 to resolve.
    }
  }
}

module.exports = processOutbox;